import { useState, type ReactNode } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { useDashboard, useDashboardBasePath } from '../DashboardContext'
import { DEMO_LAST_UPDATED } from '../executiveSnapshot'
import { SIDEBAR_ROUTES } from '../navigation'
import { DrillDetailDrawer } from './DrillDetailDrawer'
import '../accidental-dashboard.css'

const ADVISORS = ['ALL', 'Rahul Mehta', 'Priya Sharma', 'Amit Verma', 'Sneha Kapoor', 'Vikram Singh']
const INSURERS = ['ALL', 'ICICI Lombard', 'HDFC ERGO', 'Tata AIG', 'National Insurance', 'Cash']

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

export function DashboardLayout() {
  const { filters, setFilters, filterChips, removeChip, refresh } = useDashboard()
  const loc = useLocation()
  const base = useDashboardBasePath()
  const rel = loc.pathname.replace(base, '').replace(/^\//, '') || ''
  const [calOpen, setCalOpen] = useState(false)
  const [dlOpen, setDlOpen] = useState(false)
  const [navOpen, setNavOpen] = useState(false)

  const periodLabel = 'MTD: 01 Dec – 03 Dec 2026'

  return (
    <div className="ad-root">
      <header className="ad-header">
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
                  <option value="Sitapura">Sitapura</option>
                  <option value="Ajmer Road">Ajmer Road</option>
                </select>
              </label>
              <label>
                Insurer
                <select value={filters.insurer} onChange={(e) => setFilters({ insurer: e.target.value })}>
                  {INSURERS.map((i) => (
                    <option key={i} value={i}>{i === 'ALL' ? 'All insurers' : i}</option>
                  ))}
                </select>
              </label>
              <label>
                Service advisor
                <select value={filters.advisor} onChange={(e) => setFilters({ advisor: e.target.value })}>
                  {ADVISORS.map((a) => (
                    <option key={a} value={a}>{a === 'ALL' ? 'All advisors' : a}</option>
                  ))}
                </select>
              </label>
              <input type="search" placeholder="Reg, job card, claim, invoice" value={filters.search} onChange={(e) => setFilters({ search: e.target.value })} />
            </div>
          ) : null}
        </div>
        <div className="ad-header__right">
          <span>Last Updated: {DEMO_LAST_UPDATED}</span>
          <button type="button" className="ad-icon-btn" aria-label="Refresh" onClick={refresh}>↻</button>
          <button type="button" className="ad-icon-btn" aria-label="Download" onClick={() => setDlOpen(!dlOpen)}>⇩</button>
          {dlOpen ? (
            <div className="ad-cal-pop ad-cal-pop--right">
              <button type="button" className="ad-btn ad-btn--ghost" style={{ width: '100%' }} onClick={() => window.print()}>PDF / Print</button>
            </div>
          ) : null}
          <button type="button" className="ad-icon-btn ad-icon-btn--menu" aria-label="Menu" onClick={() => setNavOpen(!navOpen)}>☰</button>
        </div>
      </header>

      <div className="ad-layout">
        <nav className={`ad-sidebar${navOpen ? ' is-open' : ''}`} aria-label="Modules">
          {SIDEBAR_ROUTES.map((item) => {
            const to = item.path ? `${base}/${item.path}` : base
            const active = rel === item.path || (item.path === '' && (loc.pathname === base || loc.pathname === `${base}/`))
            return (
              <Link key={item.path || 'exec'} to={to} className={active ? 'is-active' : undefined} onClick={() => setNavOpen(false)}>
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
