import { useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { useDashboard, useDashboardBasePath } from '../DashboardContext'
import { formatLastUpdated } from '../data/aggregates'
import { SIDEBAR_ROUTES } from '../navigation'
import { DrillDetailDrawer } from './DrillDetailDrawer'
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
  const { filters, setFilters, filterChips, removeChip, refresh, lastRefresh, dataLoading, dataError, filterOptions } = useDashboard()
  const loc = useLocation()
  const base = useDashboardBasePath()
  const rel = loc.pathname.replace(base, '').replace(/^\//, '') || ''
  const [calOpen, setCalOpen] = useState(false)
  const [dlOpen, setDlOpen] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [sidebarVisible, setSidebarVisible] = useState(readSidebarPref)

  const mtdStart = `${filters.reportingDate.slice(0, 8)}01`
  const periodLabel = `MTD: ${mtdStart.slice(8, 10)} ${new Date(`${mtdStart}T12:00:00`).toLocaleDateString('en-IN', { month: 'short' })} – ${filters.reportingDate.slice(8, 10)} ${new Date(`${filters.reportingDate}T12:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}`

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
        <div className="ad-header__center" style={{ position: 'relative' }}>
          <button type="button" className="ad-cal-btn" aria-expanded={calOpen} onClick={() => setCalOpen(!calOpen)}>
            <span className="ad-cal-ic" aria-hidden>📅</span>
            {periodLabel}
          </button>
          {calOpen ? (
            <div className="ad-cal-pop" role="dialog" aria-label="Period and filters">
              <label>
                Period
                <select value={filters.period} onChange={(e) => setFilters({ period: e.target.value as typeof filters.period })}>
                  <option value="today">Today</option>
                  <option value="mtd">MTD</option>
                  <option value="ytd">YTD</option>
                  <option value="custom">Custom Range</option>
                </select>
              </label>
              <label>
                Reporting date
                <input type="date" value={filters.reportingDate} onChange={(e) => setFilters({ reportingDate: e.target.value })} />
              </label>
              <label>
                Workshop
                <select value={filters.workshop} onChange={(e) => setFilters({ workshop: e.target.value as typeof filters.workshop })}>
                  <option value="ALL">All workshops</option>
                  {filterOptions.workshops.map((w) => (
                    <option key={w} value={w}>{w}</option>
                  ))}
                </select>
              </label>
              <label>
                Insurer
                <select value={filters.insurer} onChange={(e) => setFilters({ insurer: e.target.value })}>
                  <option value="ALL">All insurers</option>
                  {filterOptions.insurers.map((i) => (
                    <option key={i} value={i}>{i}</option>
                  ))}
                </select>
              </label>
              <label>
                Service advisor
                <select value={filters.advisor} onChange={(e) => setFilters({ advisor: e.target.value })}>
                  <option value="ALL">All advisors</option>
                  {filterOptions.advisors.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </label>
              <input type="search" placeholder="Reg, job card, claim, invoice" value={filters.search} onChange={(e) => setFilters({ search: e.target.value })} />
            </div>
          ) : null}
        </div>
        <div className="ad-header__right">
          <span>Last Updated: {formatLastUpdated(lastRefresh)}{dataLoading ? ' · syncing…' : ''}{dataError ? ` · ${dataError}` : ''}</span>
          <button type="button" className="ad-icon-btn" aria-label="Refresh" onClick={refresh}>↻</button>
          <button type="button" className="ad-icon-btn" aria-label="Download" onClick={() => setDlOpen(!dlOpen)}>⇩</button>
          {dlOpen ? (
            <div className="ad-cal-pop ad-cal-pop--right">
              <button type="button" className="ad-btn ad-btn--ghost" style={{ width: '100%' }} onClick={() => window.print()}>PDF / Print</button>
            </div>
          ) : null}
        </div>
      </header>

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
                <button type="button" key={c.key} className="ad-chip" onClick={() => removeChip(c.key)}>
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
