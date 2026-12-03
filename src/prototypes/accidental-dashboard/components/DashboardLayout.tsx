import { useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { useDashboard, useDashboardBasePath } from '../DashboardContext'
import { formatLastUpdated } from '../data/aggregates'
import { SIDEBAR_ROUTES } from '../navigation'
import { DrillDetailDrawer } from './DrillDetailDrawer'
import type { DashboardStatusFilter } from '../types'
import '../accidental-dashboard.css'

const NAV_ICONS: Record<string, string> = {
  '': '▣',
  inflow: '⇅',
  'estimate-intimation': '✎',
  survey: '◎',
  'floor-wip': '⧉',
  billing: '₹',
  'delivery-order': '▤',
  'customer-payment': '◎',
  'vehicle-delivery': '⎋',
  'insurance-payment': '⛨',
  analytics: '▤',
  exceptions: '⚠',
  reports: '⇩',
  settings: '⚙',
}

function readSidebarPref(): boolean {
  try {
    return localStorage.getItem('ad-sidebar-visible') !== 'false'
  } catch {
    return true
  }
}

export function DashboardLayout() {
  const {
    filters,
    setFilters,
    setDateRange,
    filterChips,
    removeChip,
    refresh,
    lastRefresh,
    dataLoading,
    dataError,
    loadProgress,
    filterOptions,
  } = useDashboard()
  const loc = useLocation()
  const base = useDashboardBasePath()
  const rel = loc.pathname.replace(base, '').replace(/^\//, '') || ''
  const [dlOpen, setDlOpen] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [sidebarVisible, setSidebarVisible] = useState(readSidebarPref)

  function toggleSidebar() {
    setSidebarVisible((prev) => {
      const next = !prev
      try {
        localStorage.setItem('ad-sidebar-visible', String(next))
      } catch {
        /* ignore */
      }
      if (next) setMobileNavOpen(false)
      return next
    })
  }

  const sidebarShown = sidebarVisible || mobileNavOpen

  return (
    <div className={`ad-root${sidebarVisible ? '' : ' ad-root--sidebar-hidden'}`}>
      <header className="ad-header">
        <div className="ad-header__toggle">
          <button
            type="button"
            className="ad-sidebar-toggle"
            onClick={toggleSidebar}
            aria-pressed={sidebarVisible}
            aria-label={sidebarVisible ? 'Hide side menu' : 'Show side menu'}
            title={sidebarVisible ? 'Hide menu' : 'Show menu'}
          >
            {sidebarVisible ? '◀ Menu' : '▶ Menu'}
          </button>
          <button
            type="button"
            className="ad-sidebar-toggle ad-sidebar-toggle--mobile"
            onClick={() => setMobileNavOpen(!mobileNavOpen)}
            aria-expanded={mobileNavOpen}
            aria-label="Open navigation"
          >
            ☰
          </button>
        </div>
        <div className="ad-header__brand">
          <div className="ad-logo-mark" aria-hidden />
          <div className="ad-logo-text">
            <span className="ad-logo-word">TECH</span>
            <span className="ad-logo-word ad-logo-word--accent">WHEELS</span>
          </div>
          <div className="ad-header__divider" />
          <span className="ad-header__title">Accidental Department Dashboard</span>
        </div>
        <div className="ad-header__right">
          <span>
            Last Updated: {formatLastUpdated(lastRefresh)}
            {dataLoading && loadProgress ? ` · ${loadProgress.detail}` : ''}
            {!dataLoading && dataError ? ` · ${dataError}` : ''}
          </span>
          <button type="button" className="ad-icon-btn" aria-label="Refresh" onClick={refresh}>↻</button>
          <button type="button" className="ad-icon-btn" aria-label="Download" onClick={() => setDlOpen(!dlOpen)}>⇩</button>
          {dlOpen ? (
            <div className="ad-cal-pop ad-cal-pop--right">
              <button type="button" className="ad-btn ad-btn--ghost" style={{ width: '100%' }} onClick={() => window.print()}>PDF / Print</button>
            </div>
          ) : null}
        </div>
      </header>

      <div className="ad-filter-bar">
        <DateRangeFilter
          range={filters.dateRange}
          onChange={setDateRange}
          label="Period:"
          includeAll
          disabled={dataLoading}
        />
        <span className="ad-filter-sep" aria-hidden />
        <input
          className="ad-filter-search"
          type="search"
          placeholder="Search JC / reg / claim…"
          value={filters.search}
          onChange={(e) => setFilters({ search: e.target.value })}
          aria-label="Search dashboard"
        />
        <select
          className="ad-filter-sel"
          value={filters.branch}
          onChange={(e) => setFilters({ branch: e.target.value })}
          aria-label="Branch"
        >
          <option value="all">All Branches</option>
          {filterOptions.workshops.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="ad-filter-label">Advisor</span>
        <select
          className="ad-filter-sel ad-filter-sel--advisor"
          value={filters.advisor}
          onChange={(e) => setFilters({ advisor: e.target.value })}
          aria-label="Service advisor"
        >
          <option value="ALL">All Advisors</option>
          {filterOptions.advisors.map((a) => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <select
          className="ad-filter-sel"
          value={filters.insurer}
          onChange={(e) => setFilters({ insurer: e.target.value })}
          aria-label="Insurer"
        >
          <option value="ALL">All insurers</option>
          {filterOptions.insurers.map((i) => (
            <option key={i} value={i}>{i}</option>
          ))}
        </select>
        <select
          className="ad-filter-sel ad-filter-sel--status"
          value={filters.status}
          onChange={(e) => setFilters({ status: e.target.value as DashboardStatusFilter })}
          aria-label="Status"
        >
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="delivered">Delivered</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {!sidebarVisible && mobileNavOpen ? (
        <button type="button" className="ad-sidebar-backdrop" aria-label="Close menu" onClick={() => setMobileNavOpen(false)} />
      ) : null}

      <div className="ad-layout">
        <nav className={`ad-sidebar${sidebarShown ? ' is-visible' : ''}`} aria-label="Modules" aria-hidden={!sidebarShown}>
          {SIDEBAR_ROUTES.map((item) => {
            const to = item.path ? `${base}/${item.path}` : base
            const active = rel === item.path || (item.path === '' && (loc.pathname === base || loc.pathname === `${base}/`))
            return (
              <Link
                key={item.path || 'exec'}
                to={to}
                className={active ? 'is-active' : undefined}
                onClick={() => setMobileNavOpen(false)}
              >
                <span className="ad-nav-ic" aria-hidden>{NAV_ICONS[item.path] ?? '•'}</span>
                {item.label}
              </Link>
            )
          })}
        </nav>
        <main className="ad-main">
          {filterChips.length > 0 ? (
            <div className="ad-chips">
              {filterChips.map((c) => (
                <button type="button" key={String(c.key)} className="ad-chip" onClick={() => removeChip(c.key)}>
                  {c.label}: {c.value} ×
                </button>
              ))}
            </div>
          ) : null}
          <Outlet />
        </main>
      </div>
      <DrillDetailDrawer />
    </div>
  )
}